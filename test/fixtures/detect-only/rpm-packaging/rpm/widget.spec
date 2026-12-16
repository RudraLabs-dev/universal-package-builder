%global upstream_version 3.0.1
Name:           widget
Version:        %{upstream_version}
Release:        1%{?dist}
Summary:        Spec kept in a packaging directory
License:        MIT
Source0:        %{name}-%{version}.tar.gz

%description
Detection fixture: the spec lives in rpm/, its sources one level up.

%prep
%autosetup

%install

%files
